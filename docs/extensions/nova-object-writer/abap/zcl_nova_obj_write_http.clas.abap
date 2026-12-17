"! Nova object service: WRITE HTTP handler (ADR-0014 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Install ONLY in the S/4HANA development system
"! (local package $ZNOVA, own HTTP node), never on the ECC source.
"!
"!   POST <node>/dynpro   body {"PROGRAM":"ZPROG","SCREEN":"0100","TRANSPORT":"S4DK900123","DATA":{...}}
"!   POST <node>/cua      body {"PROGRAM":"ZPROG","TRANSPORT":"S4DK900123","DATA":{...}}
"!
"! Any other path or method is refused. POST needs Content-Type application/json and
"! X-Nova-Request-Id (CSRF barrier). S_ICF on the node and S_DEVELOP (activity 02) still apply.
CLASS zcl_nova_obj_write_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.
  PRIVATE SECTION.
    CONSTANTS c_handler_class TYPE seoclsname VALUE 'ZCL_NOVA_OBJ_WRITE_HTTP'.
    METHODS refuse
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                iv_reason TYPE string.
ENDCLASS.


CLASS zcl_nova_obj_write_http IMPLEMENTATION.

  METHOD if_http_extension~handle_request.
    if_http_extension~flow_rc = if_http_extension=>co_flow_ok.
    DATA(lo_reader) = NEW zcl_nova_obj_reader( ).
    DATA(lv_reason) = lo_reader->check_environment( c_handler_class ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 409 iv_reason = lv_reason ).
      RETURN.
    ENDIF.
    IF to_upper( server->request->get_header_field( '~request_method' ) ) <> `POST`.
      refuse( io_server = server iv_status = 405 iv_reason = `write service: POST only` ).
      RETURN.
    ENDIF.
    IF to_lower( server->request->get_header_field( 'content-type' ) ) NS `application/json`
        OR server->request->get_header_field( 'x-nova-request-id' ) IS INITIAL.
      refuse( io_server = server iv_status = 415
              iv_reason = `expected Content-Type application/json and X-Nova-Request-Id` ).
      RETURN.
    ENDIF.

    DATA(lo_writer) = NEW zcl_nova_obj_writer( lo_reader ).
    DATA ls_result TYPE zcl_nova_obj_writer=>ty_result.
    CASE to_lower( server->request->get_header_field( '~path_info' ) ).
      WHEN `/dynpro`.
        ls_result = lo_writer->write_dynpro( server->request->get_data( ) ).
      WHEN `/cua`.
        ls_result = lo_writer->write_cua( server->request->get_data( ) ).
      WHEN OTHERS.
        refuse( io_server = server iv_status = 404 iv_reason = `unknown operation` ).
        RETURN.
    ENDCASE.

    DATA(lv_messages) = ``.
    LOOP AT ls_result-messages INTO DATA(lv_message).
      lv_messages = lv_messages && COND #( WHEN lv_messages IS NOT INITIAL THEN `,` ) &&
                    zcl_nova_obj_reader=>json_string( lv_message ).
    ENDLOOP.
    DATA(lv_json) = |\{"service":"{ zcl_nova_obj_reader=>c_service }",| &&
                    |"contractVersion":{ zcl_nova_obj_reader=>c_contract_version },| &&
                    |"servicePackage":{ zcl_nova_obj_reader=>json_string( lo_reader->mv_service_package ) },| &&
                    |"outcome":{ zcl_nova_obj_reader=>json_string( ls_result-outcome ) },| &&
                    |"transport":{ zcl_nova_obj_reader=>json_string( ls_result-transport ) },| &&
                    |"activated":{ COND string( WHEN ls_result-activated = abap_true THEN `true` ELSE `false` ) },| &&
                    |"messages":[{ lv_messages }]| &&
                    COND string( WHEN ls_result-object IS NOT INITIAL THEN |,"object":{ ls_result-object }| ) &&
                    `}`.
    server->response->set_status( code = COND #( WHEN ls_result-outcome = `written` THEN 200
                                                  WHEN ls_result-outcome = `refused` THEN 422
                                                  ELSE 500 ) reason = `` ).
    server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    server->response->set_header_field( name = 'cache-control' value = 'no-store' ).
    server->response->set_cdata( lv_json ).
  ENDMETHOD.

  METHOD refuse.
    DATA(lv_json) = |\{"service":"{ zcl_nova_obj_reader=>c_service }",| &&
                    |"contractVersion":{ zcl_nova_obj_reader=>c_contract_version },| &&
                    |"error":{ zcl_nova_obj_reader=>json_string( iv_reason ) }\}|.
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

ENDCLASS.

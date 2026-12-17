"! ABAP Unit tests for the request parsers of ZCL_NOVA_SAP_NOTES (no database, no jobs).
CLASS ltc_parsers DEFINITION FINAL FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.
  PRIVATE SECTION.
    METHODS accepts_exact_body FOR TESTING.
    METHODS removes_duplicates FOR TESTING.
    METHODS refuses_extra_key FOR TESTING.
    METHODS refuses_short_numbers FOR TESTING.
    METHODS refuses_more_than_twenty FOR TESTING.
    METHODS refuses_all_zero FOR TESTING.
    METHODS parses_query_list FOR TESTING.
    METHODS refuses_bad_query_list FOR TESTING.
ENDCLASS.


CLASS ltc_parsers IMPLEMENTATION.

  METHOD accepts_exact_body.
    DATA(lt_notes) = zcl_nova_sap_notes=>parse_download_request( `{ "notes" : [ "0002267308", "0000000012" ] }` ).
    cl_abap_unit_assert=>assert_equals( act = lines( lt_notes ) exp = 2 ).
    cl_abap_unit_assert=>assert_equals( act = lt_notes[ 1 ] exp = '0002267308' ).
  ENDMETHOD.

  METHOD removes_duplicates.
    DATA(lt_notes) = zcl_nova_sap_notes=>parse_download_request( `{"notes":["0002267308","0002267308"]}` ).
    cl_abap_unit_assert=>assert_equals( act = lines( lt_notes ) exp = 1 ).
  ENDMETHOD.

  METHOD refuses_extra_key.
    cl_abap_unit_assert=>assert_initial(
      zcl_nova_sap_notes=>parse_download_request( `{"notes":["0002267308"],"implement":true}` ) ).
  ENDMETHOD.

  METHOD refuses_short_numbers.
    cl_abap_unit_assert=>assert_initial( zcl_nova_sap_notes=>parse_download_request( `{"notes":["2267308"]}` ) ).
  ENDMETHOD.

  METHOD refuses_more_than_twenty.
    DATA lv_body TYPE string.
    DO 21 TIMES.
      lv_body = lv_body && COND string( WHEN sy-index > 1 THEN `,` ) && |"{ sy-index WIDTH = 10 ALIGN = RIGHT PAD = '0' }"|.
    ENDDO.
    cl_abap_unit_assert=>assert_initial( zcl_nova_sap_notes=>parse_download_request( |\{"notes":[{ lv_body }]\}| ) ).
  ENDMETHOD.

  METHOD refuses_all_zero.
    cl_abap_unit_assert=>assert_initial( zcl_nova_sap_notes=>parse_download_request( `{"notes":["0000000000"]}` ) ).
  ENDMETHOD.

  METHOD parses_query_list.
    DATA(lt_notes) = zcl_nova_sap_notes=>parse_note_list( `0002267308,0000000012` ).
    cl_abap_unit_assert=>assert_equals( act = lines( lt_notes ) exp = 2 ).
  ENDMETHOD.

  METHOD refuses_bad_query_list.
    cl_abap_unit_assert=>assert_initial( zcl_nova_sap_notes=>parse_note_list( `0002267308;DELETE` ) ).
    cl_abap_unit_assert=>assert_initial( zcl_nova_sap_notes=>parse_note_list( `` ) ).
  ENDMETHOD.

ENDCLASS.
